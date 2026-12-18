const Link = require('../models/Link');
const { schemas } = require('../utils/validation');
const {generateShortCode} = require('../utils/generateShortCode');
const {validateCustomAlias} = require('../utils/generateShortCode');
const {getLocationFromIP, parseDeviceInfo, extractReferrerDomain, hashIP} = require('../utils/geoLocation')
const Analytics = require('../models/Analytics'); 

const createLink = async(req, res) => {
    try{
        const {originalUrl, customAlias, title, expiresAt} = req.body;

        if(!originalUrl) {
            return res.status(400).json({
                success: false, 
                message: 'Original URL is required'
            });
        }

        let formattedUrl = originalUrl;
        if(!originalUrl.startsWith('http://') && !originalUrl.startsWith('https://')) {
            formattedUrl = 'https://' + originalUrl;
        }

        let shortCode;

        if(customAlias){
            const validation = validateCustomAlias(customAlias);
            if(!validation.valid) {
                return res.status(400).json({
                    success: false, 
                    message: validation.message
                });
            }

            const existingAlias = await Link.findOne({customAlias});
            if(existingAlias) {
                return res.status(400).json({
                    success: false, 
                    message: 'Custom alias already exists'
                });
            }

            shortCode = customAlias;
        }
        else{
            shortCode = await generateShortCode();
        }

        const link = await Link.create({
            originalUrl: formattedUrl,
            shortCode,
            customAlias,
            userId: req.user._id,
            title: title || '',
            expiresAt: expiresAt || null
        })

        res.status(201).json({
            success: true,
            data: link
        });
    }
    catch(error){
        console.error('Create link error', error);
        res.status(500).json({
            success: false,
            message: 'Server error creating link'
        });
    }
}

const getAllLinks = async(req, res) => {
    try{
        const { value, error } = schemas.listLinks.validate(req.query);
        if (error) return res.status(400).json({ success: false, message: error.message });

        const { page, search, filter, order } = value;
        const criteria = { userId: req.user._id };
        if (search) {
            const pattern = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            criteria.$or = [{ title: pattern }, { originalUrl: pattern }, { shortCode: pattern }];
        }
        if (filter === 'recent') criteria.createdAt = { $gte: new Date(Date.now() - 7 * 86400000) };
        if (filter === 'most-clicked') criteria.clicks = { $gt: 0 };

        const direction = filter === 'all' && order === 'asc' ? 1 : -1;
        const sort = filter === 'most-clicked'
            ? { clicks: -1, createdAt: -1, _id: -1 }
            : { createdAt: direction, _id: direction };
        const query = Link.find(criteria).sort(sort);
        const pageSize = 10;
        if (page) query.skip((page - 1) * pageSize).limit(pageSize);
        const [links, total] = await Promise.all([query, page && Link.countDocuments(criteria)]);

        res.status(200).json({
            success: true,
            count: links.length,
            ...(page && { total, pages: Math.max(1, Math.ceil(total / pageSize)) }),
            data: links
        });
    }
    catch(error){
        console.error('Get all links error', error);
        res.status(500).json({
            success: false,
            message: 'Server error getting all links'
        });
    }
}

const getLinkById = async(req, res) => {
    try{
        const link = await Link.findById(req.params.id);

        if(!link) {
            return res.status(404).json({
                success: false,
                message: 'Link not found'
            });
        }

        if(link.userId.toString() !== req.user._id.toString()) {
            return res.status(401).json({
                success: false,
                message: 'Not authorized to access this link'
            });
        }

        res.status(200).json({
            success: true,
            data: link
        });
    }
    catch(error){
        console.error('Get link by id error', error);
        res.status(500).json({
            success: false,
            message: 'Server error getting link by id'
        });
    }
}

const updateLink = async (req, res) => {
    try{
        let link = await Link.findById(req.params.id);

        if(!link){
            return res.status(404).json({
                success: false,
                message: 'Link not found'
            });
        }

        if(link.userId.toString() !== req.user._id.toString()) {
            return res.status(403).json({
                success: false,
                message: 'Not authorized to update this link'
            });
        }

        const {title, isActive, expiresAt} = req.body;
        if(title !== undefined) link.title = title;
        if(isActive !== undefined) link.isActive = isActive;
        if(expiresAt !== undefined) link.expiresAt = expiresAt;

        await link.save();

        res.json({
            success: true,
            data: link
        });
    }
    catch(error){
        console.error('Update link error', error);
        res.status(500).json({
            success: false,
            message: 'Server error updating link'
        });
    }
}

const deleteLink = async(req, res) => {
    try{
        const link = await Link.findById(req.params.id);

        if(!link) {
            return res.status(404).json({
                success: false,
                message: 'Link not found'
            });
        }

        if(link.userId.toString() !== req.user._id.toString()) {
            return res.status(403).json({
                success: false,
                message: 'Not authorized to delete this link'
            });
        }

        await Analytics.deleteMany({ linkId: link._id });
        await link.deleteOne();

        res.status(200).json({
            success: true,
            message: 'Link deleted successfully'
        });
    }
    catch(error){
        console.error('Delete link error', error);
        res.status(500).json({
            success: false,
            message: 'Server error deleting link'
        });
    }
}

const redirectLink = async (req, res) => {
    try{
        const {shortCode} = req.params;

        const link = await Link.findOne({shortCode, isActive: true});

        if(!link){
            return res.status(404).json({
                success: false,
                message: 'Link not found or inactive'
            });
        }

        if(link.isExpired()){
            return res.status(404).json({
                success: false,
                message: 'Link has expired'
            })
        }

        await link.incrementClicks();

        trackAnalytics(link._id, req).catch(err =>{
            console.error('Error tracking analytics', err);
        })

        res.redirect(link.originalUrl);
    }
    catch(error){
        console.error('Redirect link error', error);
        res.status(500).json({
            success: false,
            message: 'Server error redirecting link'
        });
    }
}

const trackAnalytics = async (linkId, req) => {
    try{
        const ip = req.headers['x-forwarded-for']?.split(',')[0] ||
                   req.connection.remoteAddress ||
                   req.socket.remoteAddress ||
                   req.ip;

        const location = await getLocationFromIP(ip);
        
        const userAgent = req.headers['user-agent'] || '';
        const deviceInfo = parseDeviceInfo(userAgent);

        const referrer = req.headers.referer || req.headers.referrer || 'direct';
        const referrerDomain = extractReferrerDomain(referrer);

        await Analytics.create({
            linkId,
            country : location.country,
            city: location.city,
            region: location.region,
            device: deviceInfo.device,
            os: deviceInfo.os,
            browser: deviceInfo.browser,
            referrer,
            referrerDomain,
            userAgent,
            ipHash: hashIP(ip)
        });
    }
    catch(error){
        console.error('Error tracking analytics', error);
    }
}

module.exports = {
    createLink,
    getAllLinks,
    getLinkById,
    updateLink,
    deleteLink,
    redirectLink
}
